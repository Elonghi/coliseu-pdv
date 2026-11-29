"use client";
import { useRef, useState } from "react";
import { ScanBarcode } from "lucide-react";
import { Modal, useModalClose } from "@/components/modal";
import { useToast } from "@/components/toast";
import { linkBarcodeAction } from "@/modules/catalog/actions";

/* Código de barras no cadastro de produto: o campo só mostra o que está vinculado; quem vincula é o modal, onde o código é lido
 * com a pistola (que digita e aperta Enter) ou digitado. O modal fica dentro do formulário do produto, por isso não tem formulário
 * próprio: os botões são `type="button"` e o Enter é tratado aqui, para nunca salvar o produto sem querer. */

function BarcodeLinker({ productId, current, onLinked }: { productId?: string; current: string; onLinked: (barcode: string) => void }) {
  const close = useModalClose();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function save(barcode: string) {
    if (busy.current) return;
    busy.current = true; setPending(true); setError("");
    const result = await linkBarcodeAction({ productId: productId ?? null, barcode }).catch(() => ({ error: "Não foi possível falar com o servidor. Tente de novo." }));
    busy.current = false; setPending(false);
    if ("error" in result) {
      setError(result.error);
      // O texto fica selecionado: a próxima leitura substitui, em vez de emendar no código recusado.
      input.current?.focus(); input.current?.select();
      return;
    }
    onLinked(result.barcode); toast?.(result.ok); close?.();
  }

  return <div className="grid gap-4">
    <label className="label">Código de barras
      <input ref={input} className="field text-lg" value={value} autoComplete="off" maxLength={80} placeholder="Leia com a pistola ou digite"
        onChange={(event) => { setValue(event.target.value); setError(""); }}
        onKeyDown={(event) => { if (event.key !== "Enter") return; event.preventDefault(); if (value.trim()) void save(value); }}/>
      <span className="field-hint">{current ? <>Vinculado hoje: <b className="mono">{current}</b>. O novo código substitui este.</> : "Aponte a pistola para a embalagem. Também dá para digitar e apertar Enter."}</span>
    </label>
    {error && <p className="notice-error" role="alert">{error}</p>}
    <div className="form-actions">
      {current && <button type="button" className="btn btn-danger mr-auto" disabled={pending} onClick={() => void save("")}>Desvincular</button>}
      <button type="button" className="btn btn-ghost" onClick={() => close?.()}>Cancelar</button>
      <button type="button" className="btn btn-primary" disabled={pending || !value.trim()} aria-busy={pending} onClick={() => void save(value)}>{pending ? "Vinculando..." : "Vincular"}</button>
    </div>
  </div>;
}

export function BarcodeField({ productId, initial }: { productId?: string; initial: string | null }) {
  const [barcode, setBarcode] = useState(initial ?? "");
  return <div className="label">
    <span>Código de barras</span>
    <div className="flex flex-wrap gap-2">
      <input className="field mono flex-1 min-w-40" name="barcode" value={barcode} readOnly placeholder="Nenhum código vinculado" aria-label="Código de barras vinculado"
        onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}/>
      <Modal trigger={<><ScanBarcode size={16}/>{barcode ? "Trocar código" : "Vincular código de barras"}</>} triggerClassName="btn btn-ghost whitespace-nowrap" size="sm" title="Vincular código de barras">
        <BarcodeLinker productId={productId} current={barcode} onLinked={setBarcode}/>
      </Modal>
    </div>
    <span className="field-hint">Opcional. {productId ? "O vínculo é salvo na hora." : "O código vai junto quando você criar o produto."} Sem código na embalagem, gere um na tela de Etiquetas.</span>
  </div>;
}

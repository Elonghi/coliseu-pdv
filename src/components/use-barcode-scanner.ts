"use client";
import { useEffect, useRef, type RefObject } from "react";
import { createScanBuffer } from "@/lib/scan";

/* A pistola é um teclado: digita o código e aperta Enter. Este gancho faz a leitura funcionar sem clicar em nada:
 * - no campo de busca, o Enter entrega o que está nele;
 * - com o foco na página, num botão ou num link, a leitura é levada para o campo de busca (e o Enter não "aperta" o botão);
 * - com o foco em outro campo (desconto, pagamento), a rajada da pistola é desfeita no campo e tratada como leitura;
 * - com uma janela aberta por cima (`<dialog>` ou `data-overlay`), a leitura é entregue sem tocar no que está atrás. */

/** `search`: Enter no campo de busca (pistola ou teclado). `scan`: rajada reconhecida fora dele. */
export type ReadSource = "search" | "scan";

/* Maior intervalo entre teclas para contar como pistola. Em campo de texto é curto, para não confundir com quem digita. */
const FIELD_GAP_MS = 50;
const IDLE_GAP_MS = 300;
const NOT_TEXT = new Set(["button", "submit", "reset", "checkbox", "radio", "file", "image", "range", "color"]);

type TextField = HTMLInputElement | HTMLTextAreaElement;
const textFieldOf = (element: Element | null): TextField | null =>
  element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && !NOT_TEXT.has(element.type)) ? element : null;

/** Devolve ao campo o valor de antes da leitura, avisando o React como se a pessoa tivesse apagado o que entrou. */
function restore(field: TextField, value: string) {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

export function useBarcodeScanner(searchRef: RefObject<HTMLInputElement | null>, onRead: (code: string, source: ReadSource) => void) {
  const latest = useRef(onRead);
  useEffect(() => { latest.current = onRead; });

  useEffect(() => {
    const buffer = createScanBuffer();
    let field: TextField | null = null;
    let before = "";
    let gap = FIELD_GAP_MS;

    function onKey(event: KeyboardEvent) {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      const search = searchRef.current;

      if (event.key === "Enter") {
        const burst = buffer.take(event.timeStamp, gap);
        if (search && event.target === search) {
          event.preventDefault(); event.stopPropagation();
          // Sobrou texto de uma busca anterior antes da leitura: vale só o que a pistola mandou.
          latest.current(burst.length >= 6 && search.value.endsWith(burst) ? burst : search.value, "search");
          return;
        }
        if (burst.length < (field ? 4 : 3)) return; // Enter comum
        event.preventDefault(); event.stopPropagation();
        if (field) restore(field, before);
        latest.current(burst, "scan");
        return;
      }

      if (event.key.length !== 1) return; // Shift, setas etc. não interrompem a leitura
      if (event.repeat) { buffer.reset(); return; }

      // Fora de um campo, a leitura vai para a busca. O Espaço continua apertando o botão em foco.
      if (!textFieldOf(document.activeElement) && search && !search.disabled && event.key !== " " && !document.querySelector("dialog[open],[data-overlay]")) {
        search.focus();
        search.select();
      }
      const target = textFieldOf(document.activeElement);
      const limit = target ? FIELD_GAP_MS : IDLE_GAP_MS;
      if (buffer.push(event.key, event.timeStamp, limit)) { field = target; before = target?.value ?? ""; gap = limit; }
    }

    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [searchRef]);
}

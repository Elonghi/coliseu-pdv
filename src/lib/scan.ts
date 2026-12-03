/* Leitura da pistola. Ela funciona como um teclado: digita o texto do código e aperta Enter. Este módulo entende o que foi digitado.
 * É puro (sem Node e sem DOM) para servir ao navegador, ao servidor e aos testes. */

/** Tamanho do token assinado do QR da comanda (ver modules/comandas/token.ts). */
const COMANDA_TOKEN_CHARS = 46;

/** Texto do código de barras impresso no cartão da comanda, para pistolas que não leem QR. Só letras e números: chega igual em qualquer teclado. */
export const comandaCode = (number: number) => `CMD${String(number).padStart(4, "0")}`;

export type ParsedScan =
  | { kind: "comanda-number"; number: number }
  /** Só o número com quatro dígitos ("0010" = comanda 10, "0100" = comanda 100). Pode ser também um código curto de produto: quem resolve decide (ver `resolveScan`). */
  | { kind: "comanda-digits"; number: number; code: string }
  | { kind: "comanda-link"; token: string }
  | { kind: "code"; code: string };

const swapCase = (value: string) => value.replace(/[A-Za-z]/g, (letter) => letter <= "Z" ? letter.toLowerCase() : letter.toUpperCase());

/* O QR da comanda é o link "…/pedidos/<token>". Se o teclado do computador for diferente do da pistola, ":" e "/" chegam trocados
 * (no ABNT2 viram "Ç" e ";"), mas o token só usa letras, números, "-" e "_", que não mudam. Com o Caps Lock ligado a caixa inverte. */
const COMANDA_LINK = new RegExp(`pedidos.{0,3}?([A-Za-z0-9_-]{${COMANDA_TOKEN_CHARS}})$`);

export function parseScan(raw: string): ParsedScan | null {
  const text = raw.trim();
  if (!text) return null;
  const card = /^cmd[ -]?(\d{1,4})$/i.exec(text);
  if (card && Number(card[1]) > 0) return { kind: "comanda-number", number: Number(card[1]) };
  const link = COMANDA_LINK.exec(text.includes("PEDIDOS") ? swapCase(text) : text);
  if (link) return { kind: "comanda-link", token: link[1] };
  // Cartão com o número da comanda em quatro dígitos, com zeros à frente. Com menos ou mais dígitos (um SKU digitado, um EAN) segue como código.
  const digits = /^\d{4}$/.test(text) ? Number(text) : 0;
  if (digits > 0) return { kind: "comanda-digits", number: digits, code: text };
  return { kind: "code", code: text };
}

/** Parece um código de barras, e não um nome digitado. */
export const looksLikeBarcode = (code: string) => /^\d{6,}$/.test(code.trim());

/** Como o código é gravado no produto: sem espaços nas pontas; em código numérico, sem os espaços que a embalagem imprime. */
export function normalizeBarcode(raw: string | null | undefined) {
  const code = (raw ?? "").trim();
  return (/^[\d\s]+$/.test(code) ? code.replace(/\s/g, "") : code) || null;
}

/** Formas em que o mesmo código aparece: o EAN-13 pode vir como GTIN-14 (com zeros à frente) e o UPC-A de 12 dígitos como EAN-13. */
export function barcodeVariants(raw: string): string[] {
  const code = normalizeBarcode(raw);
  if (!code) return [];
  const variants = new Set([code]);
  if (/^\d+$/.test(code)) {
    const bare = code.replace(/^0+/, "");
    // Código curto demais não é expandido: com zeros à frente, qualquer número pequeno acharia notas que não têm nada a ver.
    if (bare.length >= 7) {
      variants.add(bare);
      for (const size of [8, 12, 13, 14]) if (bare.length <= size) variants.add(bare.padStart(size, "0"));
    }
  }
  return [...variants];
}

/** O código de barras de um produto casa com o texto digitado na busca: parte do código, ou o código lido pela pistola (com as formas equivalentes). */
export function barcodeMatchesSearch(barcode: string | null | undefined, search: string) {
  const typed = normalizeBarcode(search);
  if (!barcode || !typed) return false;
  return barcodeVariants(typed).includes(barcode) || barcode.toLocaleLowerCase("pt-BR").includes(typed.toLocaleLowerCase("pt-BR"));
}

/** Por que um texto não pode ser o código de barras de um produto (ou `null` se pode). */
export function barcodeProblem(code: string) {
  const kind = parseScan(code)?.kind;
  if (kind !== "code" && kind !== "comanda-digits") return "Esse é o código de uma comanda, não de um produto.";
  if (code.length > 64) return "O código de barras tem no máximo 64 caracteres.";
  return null;
}

/** Junta as teclas que chegam em rajada, como a pistola manda. Quem digita à mão não mantém o ritmo. */
export function createScanBuffer() {
  let text = "";
  let last = 0;
  return {
    /** Acrescenta uma tecla. Devolve `true` quando ela começa uma sequência nova. */
    push(key: string, at: number, maxGapMs: number) {
      const fresh = !text || at - last > maxGapMs;
      text = fresh ? key : text + key;
      last = at;
      return fresh;
    },
    /** No Enter: o que chegou em rajada até agora (vazio se houve pausa). Sempre recomeça. */
    take(at: number, maxGapMs: number) {
      const result = at - last <= maxGapMs ? text : "";
      text = "";
      return result;
    },
    reset() { text = ""; },
  };
}

/** O que o PDV recebe ao lançar um produto na comanda ativa (POST /api/pos/comanda-item): o item, com a quantidade total dele na conta, e a conta atualizada. */
export type LaunchResult = { added: { productId: string; name: string; unitPriceCents: number; quantity: number }; comanda: ScanComanda };

/* O que a consulta de um código devolve ao PDV (GET /api/pos/scan). */
export type ScanProduct = {
  id: string; sku: string; barcode: string | null; name: string; imageKey: string | null;
  salePriceCents: number; maxDiscountBps: number; stockQuantity: number; unitCode: string;
};
/** Uma linha da conta da comanda: o mesmo produto ao mesmo preço, somado. */
export type ScanComandaItem = { productId: string; name: string; quantity: number; unitPriceCents: number };
export const comandaItemKey = (item: Pick<ScanComandaItem, "productId" | "unitPriceCents">) => `${item.productId}:${item.unitPriceCents}`;

/** Atualiza a lista que o caixa já mostra com a conta recém-lida do servidor, mantendo a ordem de chegada: quem já estava fica no lugar (com a quantidade
 * nova), quem é novo entra no fim, como no carrinho, e quem saiu da conta sai da lista. */
export function mergeComandaItems(shown: ScanComandaItem[], fresh: ScanComandaItem[]): ScanComandaItem[] {
  const byKey = new Map(fresh.map((item) => [comandaItemKey(item), item]));
  const kept = shown.flatMap((item) => byKey.get(comandaItemKey(item)) ?? []);
  const known = new Set(kept.map(comandaItemKey));
  return [...kept, ...fresh.filter((item) => !known.has(comandaItemKey(item)))];
}

export type ScanComanda = {
  comandaId: string; number: number; active: boolean;
  /** `null` quando a comanda está livre. */
  session: null | {
    id: string; playerName: string; provisional: boolean; openedAt: string; totalCents: number;
    /** Pedidos do cliente ainda não marcados como entregues. */
    pendingOrders: number;
    items: ScanComandaItem[];
  };
};
export type ScanResult =
  | { type: "product"; product: ScanProduct }
  | { type: "comanda"; comanda: ScanComanda }
  /** O código é conhecido, mas não dá para usar (sem estoque, inativo, comanda que não vale). */
  | { type: "problem"; message: string }
  /** Nenhum produto com esse código exato. */
  | { type: "not-found"; message: string };

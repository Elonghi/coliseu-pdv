import { normalizeBarcode } from "@/lib/scan";

/* Busca de itens nas notas fiscais: quais notas trazem um produto, achado pelo código de barras ou pelo nome.
 * Este módulo é puro (sem banco e sem DOM): tipos do resultado e regras de como o texto digitado vira filtro. */

export type SearchMode = "barcode" | "name";

/** Por que um item entrou na busca por código: EAN impresso na nota, produto cadastrado com esse código, ou código do item no fornecedor. */
export type MatchReason = "EAN" | "PRODUCT" | "CODE";

export type FoundItem = {
  itemNumber: number;
  description: string;
  ean: string | null;
  productCode: string | null;
  unit: string | null;
  quantity: number | null;
  unitValueCents: number | null;
  totalCents: number | null;
  /** Nome do produto cadastrado ligado ao item (quando a nota já deu entrada no estoque). */
  productName: string | null;
  /** Só na busca por código. */
  reason: MatchReason | null;
};

export type InvoiceStatus = "AUTHORIZED" | "CANCELED" | "DENIED" | "UNKNOWN";

export type FoundInvoice = {
  id: string;
  number: string | null;
  series: string | null;
  issueAt: string | null;
  status: InvoiceStatus;
  issuerName: string | null;
  totalCents: number | null;
  storeName: string;
  items: FoundItem[];
};

export type FoundInvoices = {
  mode: SearchMode;
  /** O que foi procurado, já tratado (código sem espaços; nome como digitado). */
  query: string;
  /** Quantas notas casam (podem ser mais que as mostradas). */
  total: number;
  invoices: FoundInvoice[];
  /** Notas que só têm o resumo da SEFAZ, sem XML completo: não têm itens e por isso não entram na busca. */
  withoutItems: number;
};

export const MAX_QUERY_LENGTH = 80;
export const MIN_CODE_LENGTH = 4;
export const MIN_NAME_LENGTH = 2;
const MAX_NAME_WORDS = 6;

/** Sem acentos e em minúsculas, para achar "açúcar" digitando "acucar" (e vice-versa). */
export const foldText = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/* Mesma troca de acentos feita no banco (`translate`), para o texto da nota e o digitado ficarem iguais. As listas são montadas
 * juntas para nunca ficarem com tamanhos diferentes (o `translate` troca letra por letra, na mesma posição). */
const ACCENT_GROUPS: [accents: string, plain: string][] = [
  ["ÁÀÂÃÄ", "A"], ["ÉÈÊË", "E"], ["ÍÌÎÏ", "I"], ["ÓÒÔÕÖ", "O"], ["ÚÙÛÜ", "U"], ["Ç", "C"], ["Ñ", "N"],
].map(([accents, plain]) => [accents.normalize("NFC"), plain]);
const ACCENTED = ACCENT_GROUPS.flatMap(([accents]) => [accents, accents.toLowerCase()]).join("");
const PLAIN = ACCENT_GROUPS.flatMap(([accents, plain]) => [plain.repeat(accents.length), plain.toLowerCase().repeat(accents.length)]).join("");

/** Trecho de SQL que tira os acentos de uma coluna. Só recebe nomes de coluna escritos no código, nunca texto do usuário. */
export const foldSql = (column: string) => `translate(${column}, '${ACCENTED}', '${PLAIN}')`;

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

const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");

/** Padrões para `ILIKE`, um por palavra: todas precisam aparecer (em qualquer ordem), sem diferenciar maiúsculas nem acentos. */
export function namePatterns(raw: string): string[] {
  return foldText(raw).split(/\s+/).filter(Boolean).slice(0, MAX_NAME_WORDS).map((word) => `%${escapeLike(word)}%`);
}

/** Tamanho do que foi digitado, sem contar espaços (para exigir um mínimo antes de buscar). */
export const typedLength = (raw: string) => foldText(raw).replace(/\s+/g, "").length;

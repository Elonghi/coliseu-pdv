import { pool } from "@/db";
import { AppError } from "@/lib/errors";
import {
  foldSql, MAX_QUERY_LENGTH, MIN_CODE_LENGTH, MIN_NAME_LENGTH, namePatterns, typedLength,
  type FoundInvoice, type FoundInvoices, type FoundItem, type InvoiceStatus, type MatchReason, type SearchMode,
} from "@/lib/fiscal-item-search";
import { barcodeVariants } from "@/lib/scan";

/* Quais notas trazem um produto. Roda com o escopo da requisição: as travas do banco já limitam às lojas que a pessoa enxerga
 * (uma loja, ou todas as dela na visão consolidada). Notas só com resumo da SEFAZ não têm itens e por isso não aparecem. */

const INVOICE_LIMIT = 50;

/* Filtro sobre um item `i` (e o produto cadastrado ligado a ele, `p`). O parâmetro $1 é sempre uma lista de texto:
 * - código: as formas do código; vale o EAN da nota, o código do item no fornecedor ou o código de barras do produto cadastrado;
 * - nome: um padrão por palavra; cada palavra precisa estar na descrição da nota ou no nome do produto cadastrado. */
const condition: Record<SearchMode, string> = {
  barcode: "(i.ean = ANY($1::text[]) OR i.product_code = ANY($1::text[]) OR p.barcode = ANY($1::text[]))",
  name: `NOT EXISTS (SELECT 1 FROM unnest($1::text[]) AS w(pattern)
    WHERE NOT (${foldSql("i.description")} ILIKE w.pattern OR ${foldSql("coalesce(p.name, '')")} ILIKE w.pattern))`,
};

const reasonSql: Record<SearchMode, string> = {
  barcode: "CASE WHEN i.ean = ANY($1::text[]) THEN 'EAN' WHEN p.barcode = ANY($1::text[]) THEN 'PRODUCT' ELSE 'CODE' END",
  name: "NULL::text",
};

/** O banco devolve `bigint` e `numeric` como texto. */
const num = (value: string | number | null) => value === null ? null : Number(value);

type InvoiceRow = { id: string; number: string | null; series: string | null; issue_at: Date | null; status: InvoiceStatus; issuer_name: string | null; total_cents: string | number | null; store_name: string; total: number };
type ItemRow = {
  invoice_id: string; item_number: number; description: string; ean: string | null; product_code: string | null; unit: string | null;
  quantity: string | null; unit_value_cents: string | number | null; total_cents: string | number | null; product_name: string | null; reason: MatchReason | null;
};

export async function searchInvoiceItems(mode: SearchMode, raw: string): Promise<FoundInvoices> {
  const text = raw.trim().slice(0, MAX_QUERY_LENGTH);
  let filter: string[];
  let query: string;
  if (mode === "barcode") {
    filter = barcodeVariants(text);
    query = filter[0] ?? "";
    if (query.length < MIN_CODE_LENGTH) throw new AppError("Leia ou digite o código de barras completo.", 422, "VALIDATION_ERROR");
  } else {
    if (typedLength(text) < MIN_NAME_LENGTH) throw new AppError("Digite pelo menos 2 letras do nome do produto.", 422, "VALIDATION_ERROR");
    filter = namePatterns(text);
    query = text.replace(/\s+/g, " ");
  }

  const [invoices, uncovered] = await Promise.all([
    pool.query<InvoiceRow>(`SELECT f.id, f.number, f.series, f.issue_at, f.status, f.issuer_name, f.total_cents, s.name AS store_name, count(*) OVER()::int AS total
      FROM fiscal_invoices f JOIN stores s ON s.id = f.store_id
      WHERE EXISTS (SELECT 1 FROM fiscal_invoice_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.invoice_id = f.id AND ${condition[mode]})
      ORDER BY f.issue_at DESC NULLS LAST, f.created_at DESC LIMIT ${INVOICE_LIMIT}`, [filter]),
    pool.query<{ n: number }>("SELECT count(*)::int AS n FROM fiscal_invoices WHERE NOT has_full_xml"),
  ]);

  const items = invoices.rows.length
    ? await pool.query<ItemRow>(`SELECT i.invoice_id, i.item_number, i.description, i.ean, i.product_code, i.unit, i.quantity, i.unit_value_cents, i.total_cents,
        p.name AS product_name, ${reasonSql[mode]} AS reason
      FROM fiscal_invoice_items i LEFT JOIN products p ON p.id = i.product_id
      WHERE i.invoice_id = ANY($2::uuid[]) AND ${condition[mode]}
      ORDER BY i.invoice_id, i.item_number`, [filter, invoices.rows.map((row) => row.id)])
    : { rows: [] as ItemRow[] };

  const byInvoice = new Map<string, FoundItem[]>();
  for (const row of items.rows) {
    const found: FoundItem = {
      itemNumber: row.item_number, description: row.description, ean: row.ean, productCode: row.product_code, unit: row.unit,
      quantity: num(row.quantity), unitValueCents: num(row.unit_value_cents), totalCents: num(row.total_cents), productName: row.product_name, reason: row.reason,
    };
    byInvoice.set(row.invoice_id, [...(byInvoice.get(row.invoice_id) ?? []), found]);
  }

  return {
    mode,
    query,
    total: invoices.rows[0]?.total ?? 0,
    invoices: invoices.rows.map((row): FoundInvoice => ({
      id: row.id, number: row.number, series: row.series, issueAt: row.issue_at?.toISOString() ?? null, status: row.status,
      issuerName: row.issuer_name, totalCents: num(row.total_cents), storeName: row.store_name, items: byInvoice.get(row.id) ?? [],
    })),
    withoutItems: uncovered.rows[0]?.n ?? 0,
  };
}

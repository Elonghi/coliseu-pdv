import { pool } from "@/db";

/* Relatório de vendas por produto: quais produtos mais saíram, quanto de lucro cada um deu e a margem. Só entra venda confirmada.
 * O custo é o que o produto custava (custo médio) no momento da venda, guardado em cada item (sale_items.unit_cost_cents). */

type FilterUser = { id: string; role: "ADMIN" | "OPERATOR" };
type FilterQuery = Record<string, string | undefined>;

/** Filtros comuns da tela de vendas (período, operador e pagamento). `withStatus` inclui o filtro de situação, que só vale na lista de vendas. */
export function salesFilter(user: FilterUser, query: FilterQuery, withStatus: boolean) {
  const values: unknown[] = [];
  const where: string[] = [];
  if (user.role !== "ADMIN") { values.push(user.id); where.push(`s.operator_id=$${values.length}`); }
  if (query.from) { values.push(query.from); where.push(`s.created_at >= $${values.length}::date`); }
  if (query.to) { values.push(query.to); where.push(`s.created_at < $${values.length}::date + interval '1 day'`); }
  if (query.operator && user.role === "ADMIN") { values.push(query.operator); where.push(`s.operator_id=$${values.length}`); }
  if (withStatus && query.status) { values.push(query.status); where.push(`s.status=$${values.length}`); }
  if (query.payment) { values.push(query.payment); where.push(`EXISTS(SELECT 1 FROM payments px WHERE px.sale_id=s.id AND px.method_code=$${values.length})`); }
  return { values, where };
}

export type SoldProductSort = "units" | "revenue" | "profit" | "margin";
export const soldProductSorts: { value: SoldProductSort; label: string }[] = [
  { value: "units", label: "Mais vendidos" },
  { value: "revenue", label: "Maior faturamento" },
  { value: "profit", label: "Maior lucro" },
  { value: "margin", label: "Maior margem" },
];
const orderBy: Record<SoldProductSort, string> = {
  units: "units DESC, revenue_cents DESC, name",
  revenue: "revenue_cents DESC, units DESC, name",
  profit: "profit_cents DESC, units DESC, name",
  margin: "margin_bps DESC NULLS LAST, units DESC, name",
};

export type SoldProductRow = {
  product_id: string; name: string; sku: string; units: number; sales: number;
  revenue_cents: number; cost_cents: number; discount_cents: number; profit_cents: number;
  /** Lucro sobre o faturamento, em centésimos de ponto (2500 = 25%). Vazio quando o faturamento do período foi zero. */
  margin_bps: number | null;
  total_count: number;
};
export type SoldProductsSummary = { products: number; units: number; revenue_cents: number; cost_cents: number; profit_cents: number; discount_cents: number };

const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");

type Options = { where: string[]; values: unknown[]; search?: string; sort?: SoldProductSort; page: number; perPage: number };

function soldProductsFilter({ where, values, search }: Pick<Options, "where" | "values" | "search">) {
  const params = [...values];
  const clauses = ["s.status='CONFIRMED'", ...where];
  if (search) { params.push(`%${escapeLike(search)}%`); clauses.push(`(si.product_name ILIKE $${params.length} OR si.sku ILIKE $${params.length})`); }
  return { params, clause: `WHERE ${clauses.join(" AND ")}` };
}

export async function listSoldProducts(options: Options) {
  const { params, clause } = soldProductsFilter(options);
  params.push(options.perPage, (options.page - 1) * options.perPage);
  const result = await pool.query<SoldProductRow>(`SELECT si.product_id,
      (array_agg(si.product_name ORDER BY s.created_at DESC))[1] AS name,(array_agg(si.sku ORDER BY s.created_at DESC))[1] AS sku,
      sum(si.quantity)::int AS units,count(DISTINCT si.sale_id)::int AS sales,
      sum(si.total_cents)::float8 AS revenue_cents,sum(si.unit_cost_cents::bigint*si.quantity)::float8 AS cost_cents,sum(si.discount_cents)::float8 AS discount_cents,
      sum(si.total_cents-si.unit_cost_cents::bigint*si.quantity)::float8 AS profit_cents,
      CASE WHEN sum(si.total_cents)>0 THEN round(sum(si.total_cents-si.unit_cost_cents::bigint*si.quantity)::numeric*10000/sum(si.total_cents))::int END AS margin_bps,
      count(*) OVER()::int AS total_count
    FROM sale_items si JOIN sales s ON s.id=si.sale_id ${clause}
    GROUP BY si.product_id ORDER BY ${orderBy[options.sort ?? "units"]} LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  return result.rows;
}

export async function soldProductsSummary(options: Pick<Options, "where" | "values" | "search">): Promise<SoldProductsSummary> {
  const { params, clause } = soldProductsFilter(options);
  const result = await pool.query<SoldProductsSummary>(`SELECT count(DISTINCT si.product_id)::int AS products,COALESCE(sum(si.quantity),0)::int AS units,
      COALESCE(sum(si.total_cents),0)::float8 AS revenue_cents,COALESCE(sum(si.unit_cost_cents::bigint*si.quantity),0)::float8 AS cost_cents,
      COALESCE(sum(si.total_cents-si.unit_cost_cents::bigint*si.quantity),0)::float8 AS profit_cents,COALESCE(sum(si.discount_cents),0)::float8 AS discount_cents
    FROM sale_items si JOIN sales s ON s.id=si.sale_id ${clause}`, params);
  return result.rows[0];
}

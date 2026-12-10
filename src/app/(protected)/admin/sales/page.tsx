import Link from "next/link";
import { Ban, Boxes, Coins, Percent, Receipt, ShoppingBag, TrendingUp, Wallet } from "lucide-react";
import { FilterBar, SearchField } from "@/components/filter-bar";
import { Badge, Chips, DateTimeCell, EmptyState, PageHeader, Pagination, StatCard, Tabs } from "@/components/ui";
import { pool } from "@/db";
import { formatMoney, saleNumber } from "@/lib/money";
import { queryHref, todayInSaoPaulo } from "@/lib/query-string";
import { hasPermission, permissions } from "@/modules/auth/permissions";
import { requirePermission } from "@/modules/auth/session";
import { listSoldProducts, salesFilter, soldProductSorts, soldProductsSummary, type SoldProductSort } from "@/modules/sales/report";

export const dynamic = "force-dynamic";
const PAGE_SIZE = 50;
const BASE = "/admin/sales";
const percent = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export default async function SalesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requirePermission(permissions.SALES_VIEW);
  const query = await searchParams;
  const view = query.view === "products" ? "products" : "sales";
  const page = Math.max(1, Number(query.page) || 1);

  const today = todayInSaoPaulo();
  const periods = [
    { label: "Hoje", from: today, to: today },
    { label: "7 dias", from: todayInSaoPaulo(-6), to: today },
    { label: "30 dias", from: todayInSaoPaulo(-29), to: today },
    { label: "Este mês", from: `${today.slice(0, 8)}01`, to: today },
  ];
  const noPeriod = !query.from && !query.to;
  const periodChips = <div className="toolbar-row chip-row">
    <Chips label="Período" items={[
      { label: "Todo o histórico", href: queryHref(BASE, query, { from: null, to: null }), active: noPeriod },
      ...periods.map((period) => ({ label: period.label, href: queryHref(BASE, query, { from: period.from, to: period.to }), active: query.from === period.from && query.to === period.to })),
    ]}/>
  </div>;
  const tabs = <Tabs label="Visões de vendas" items={[
    { href: queryHref(BASE, query, { view: null, sort: null, product: null }), label: "Vendas", active: view === "sales" },
    { href: queryHref(BASE, query, { view: "products", status: null }), label: "Produtos vendidos", active: view === "products" },
  ]}/>;
  const description = user.role === "ADMIN" ? "Consulte, filtre e cancele vendas realizadas no PDV." : "Exibindo somente as suas vendas.";
  const [operators, methods] = await Promise.all([
    user.role === "ADMIN" ? pool.query("SELECT id,name FROM users ORDER BY name") : Promise.resolve({ rows: [] }),
    pool.query("SELECT code,name FROM payment_methods ORDER BY sort_order"),
  ]);
  const commonFilters = <>
    {periodChips}
    <label className="toolbar-field">De<input className="field" type="date" name="from" defaultValue={query.from}/></label>
    <label className="toolbar-field">Até<input className="field" type="date" name="to" defaultValue={query.to}/></label>
    {user.role === "ADMIN" && <label className="toolbar-field">Operador<select className="field" name="operator" defaultValue={query.operator ?? ""}><option value="">Todos</option>{operators.rows.map((operator) => <option value={operator.id} key={operator.id}>{operator.name}</option>)}</select></label>}
    <label className="toolbar-field">Pagamento<select className="field" name="payment" defaultValue={query.payment ?? ""}><option value="">Todos</option>{methods.rows.map((method) => <option value={method.code} key={method.code}>{method.name}</option>)}</select></label>
  </>;

  if (view === "products") {
    const filter = salesFilter(user, query, false);
    const search = query.product?.trim().slice(0, 120) || undefined;
    const sort = soldProductSorts.some((item) => item.value === query.sort) ? query.sort as SoldProductSort : "units";
    const canSeeProfit = user.role === "ADMIN";
    const canOpenProducts = hasPermission(user, permissions.CATALOG_MANAGE);
    const [rows, summary] = await Promise.all([
      listSoldProducts({ ...filter, search, sort, page, perPage: PAGE_SIZE }),
      soldProductsSummary({ ...filter, search }),
    ]);
    const total = rows[0]?.total_count ?? 0;
    const hasFilters = Boolean(query.from || query.to || query.operator || query.payment || search);
    const margin = summary.revenue_cents > 0 ? (summary.profit_cents / summary.revenue_cents) * 100 : null;
    return <div className="section-gap">
      <PageHeader eyebrow="Relatórios" title="Vendas" description={user.role === "ADMIN" ? "Quais produtos mais saíram, quanto cada um deu de lucro e a margem. Só vendas confirmadas." : "Os produtos das suas vendas confirmadas."}/>
      {tabs}

      <FilterBar clearHref={queryHref(BASE, {}, { view: "products" })} hasFilters={hasFilters}>
        <SearchField name="product" defaultValue={search} placeholder="Nome ou SKU do produto" label="Produto"/>
        {commonFilters}
        <Chips label="Ordenar por" items={soldProductSorts.map((item) => ({ label: item.label, href: queryHref(BASE, query, { sort: item.value === "units" ? null : item.value }), active: sort === item.value }))}/>
      </FilterBar>

      <section className="stat-grid" aria-label="Resumo dos produtos vendidos">
        <StatCard icon={Boxes} label="Produtos vendidos" value={summary.products} hint={`${summary.units} unidade(s) no período`}/>
        <StatCard tone="ok" icon={Wallet} label="Faturamento" value={formatMoney(summary.revenue_cents)} hint={summary.discount_cents ? `Já com ${formatMoney(summary.discount_cents)} de descontos` : "Sem descontos no período"}/>
        {canSeeProfit && <StatCard tone={summary.profit_cents < 0 ? "danger" : "info"} icon={Coins} label="Lucro" value={formatMoney(summary.profit_cents)} hint={`Custo dos produtos: ${formatMoney(summary.cost_cents)}`}/>}
        {canSeeProfit && <StatCard icon={Percent} label="Margem" value={margin === null ? "—" : `${percent.format(margin)}%`} hint="Lucro sobre o faturamento"/>}
      </section>

      <section className="card" aria-label="Produtos vendidos">
        <div className="panel-head"><div><h2 className="panel-title">{total} produto(s) vendido(s)</h2>{canSeeProfit && <p className="panel-desc">Lucro = valor vendido (com descontos) menos o custo do produto na hora da venda. Margem = lucro ÷ valor vendido.</p>}</div></div>
        {rows.length ? <div className="table-wrap"><table>
          <thead><tr><th>#</th><th>Produto</th><th className="num">Vendidos</th><th className="num">Vendas</th><th className="num">Faturamento</th>{canSeeProfit && <><th className="num">Custo</th><th className="num">Lucro</th><th className="num">Margem</th></>}</tr></thead>
          <tbody>{rows.map((row, index) => <tr key={row.product_id}>
            <td className="muted">{(page - 1) * PAGE_SIZE + index + 1}</td>
            <td className="cell-wrap"><span className="cell-main">{canOpenProducts ? <Link className="link-row" href={`/admin/products/${row.product_id}`}><b>{row.name}</b></Link> : <b>{row.name}</b>}<small>{row.sku}</small></span></td>
            <td className="num"><b>{row.units}</b></td>
            <td className="num">{row.sales}</td>
            <td className="num"><span className="cell-main"><b>{formatMoney(row.revenue_cents)}</b>{row.discount_cents > 0 && <small>− {formatMoney(row.discount_cents)} de desconto</small>}</span></td>
            {canSeeProfit && <>
              <td className="num">{formatMoney(row.cost_cents)}</td>
              <td className={`num ${row.profit_cents < 0 ? "neg" : ""}`}><b>{formatMoney(row.profit_cents)}</b></td>
              <td className={`num ${row.profit_cents < 0 ? "neg" : ""}`}>{row.margin_bps === null ? "—" : `${percent.format(row.margin_bps / 100)}%`}</td>
            </>}
          </tr>)}</tbody>
        </table></div> : <EmptyState icon={Boxes} title="Nenhum produto vendido" description={hasFilters ? "Nenhuma venda confirmada corresponde aos filtros aplicados." : "Os produtos vendidos no PDV aparecem aqui."}/>}
      </section>
      <Pagination pathname={BASE} query={query} page={page} perPage={PAGE_SIZE} total={total}/>
    </div>;
  }

  const filter = salesFilter(user, query, true);
  const clause = filter.where.length ? `WHERE ${filter.where.join(" AND ")}` : "";
  const values = filter.values;
  const listValues = [...values, PAGE_SIZE, (page - 1) * PAGE_SIZE];
  const [sales, summary] = await Promise.all([
    pool.query(`SELECT s.id,s.created_at,s.total_cents,s.status,u.name operator,string_agg(pm.name,', ' ORDER BY pm.sort_order) payments,
      EXISTS(SELECT 1 FROM sale_items fi WHERE fi.sale_id=s.id AND fi.discount_forced) forced_discount
      FROM sales s JOIN users u ON u.id=s.operator_id JOIN payments p ON p.sale_id=s.id JOIN payment_methods pm ON pm.code=p.method_code
      ${clause} GROUP BY s.id,u.name ORDER BY s.created_at DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, listValues),
    pool.query<{ total: number; canceled: number; revenue_cents: number }>(`SELECT count(*)::int total,count(*) FILTER (WHERE s.status='CANCELED')::int canceled,COALESCE(sum(s.total_cents) FILTER (WHERE s.status='CONFIRMED'),0)::float8 revenue_cents FROM sales s ${clause}`, values),
  ]);
  const { total, canceled, revenue_cents: revenue } = summary.rows[0];
  const confirmed = total - canceled;
  const hasFilters = Boolean(query.from || query.to || query.operator || query.status || query.payment);

  return <div className="section-gap">
    <PageHeader eyebrow="Relatórios" title="Vendas" description={description}/>
    {tabs}

    <FilterBar clearHref={BASE} hasFilters={hasFilters}>
      {commonFilters}
      <label className="toolbar-field">Status<select className="field" name="status" defaultValue={query.status ?? ""}><option value="">Todos</option><option value="CONFIRMED">Confirmada</option><option value="CANCELED">Cancelada</option></select></label>
    </FilterBar>

    <section className="stat-grid" aria-label="Resumo do filtro">
      <StatCard icon={ShoppingBag} label="Vendas no filtro" value={total} hint={`${confirmed} confirmada(s)`}/>
      <StatCard tone="ok" icon={Wallet} label="Faturamento" value={formatMoney(revenue)} hint="Somente vendas confirmadas"/>
      <StatCard icon={TrendingUp} label="Ticket médio" value={formatMoney(confirmed ? Math.round(revenue / confirmed) : 0)} hint="Por venda confirmada"/>
      <StatCard tone={canceled ? "danger" : undefined} icon={Ban} label="Canceladas" value={canceled}/>
    </section>

    <section className="card">
      {sales.rowCount ? <div className="table-wrap"><table>
        <thead><tr><th>Número</th><th>Data</th><th>Operador</th><th>Pagamento</th><th className="num">Total</th><th>Status</th><th className="col-actions"><span className="sr-only">Ações</span></th></tr></thead>
        <tbody>{sales.rows.map((sale) => <tr key={sale.id}>
          <td><Link className="link-row mono" href={`/admin/sales/${sale.id}`}>{saleNumber(sale.id)}</Link></td>
          <td><DateTimeCell value={sale.created_at}/></td>
          <td>{sale.operator}</td>
          <td><div className="chip-group">{String(sale.payments).split(", ").map((method) => <Badge key={method}>{method}</Badge>)}</div></td>
          <td className="num"><b>{formatMoney(sale.total_cents)}</b></td>
          <td><span className="cell-main"><Badge tone={sale.status === "CONFIRMED" ? "ok" : "danger"} dot>{sale.status === "CONFIRMED" ? "Confirmada" : "Cancelada"}</Badge>{sale.forced_discount && <small className="neg">Desconto forçado</small>}</span></td>
          <td className="col-actions"><Link className="btn btn-ghost btn-sm" href={`/admin/sales/${sale.id}`}>Detalhes</Link></td>
        </tr>)}</tbody>
      </table></div> : <EmptyState icon={Receipt} title="Nenhuma venda encontrada" description={hasFilters ? "Nenhuma venda corresponde aos filtros aplicados." : "As vendas feitas no PDV aparecem aqui."}/>}
    </section>
    <Pagination pathname={BASE} query={query} page={page} perPage={PAGE_SIZE} total={total}/>
  </div>;
}

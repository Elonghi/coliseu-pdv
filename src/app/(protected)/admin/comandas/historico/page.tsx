import Link from "next/link";
import { Ban, CheckCircle2, Receipt, Store, Wallet } from "lucide-react";
import { ComandaTabs } from "@/components/comandas/comanda-tabs";
import { FilterBar, SearchField } from "@/components/filter-bar";
import { Badge, Chips, DateTimeCell, EmptyState, PageHeader, Pagination, StatCard } from "@/components/ui";
import { pool } from "@/db";
import { formatDateTime } from "@/lib/format";
import { formatMoney, saleNumber } from "@/lib/money";
import { queryHref } from "@/lib/query-string";
import { hasPermission, permissions } from "@/modules/auth/permissions";
import { requirePermission } from "@/modules/auth/session";
import { comandaHistoryStats, listComandaHistory, type HistoryFilters } from "@/modules/comandas/service";

export const dynamic = "force-dynamic";
const PER_PAGE = 40;
const BASE = "/admin/comandas/historico";
const statusByParam = { open: "OPEN", closed: "CLOSED", canceled: "CANCELED" } as const;
const isDate = (value?: string) => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));

export default async function ComandaHistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requirePermission(permissions.CASH_MANAGE);
  const isAdmin = user.role === "ADMIN";
  const header = <PageHeader eyebrow="Operação" title="Histórico de comandas" description="Todos os atendimentos de comanda da loja: quem foi, quando abriu e fechou, o que consumiu e quanto deu. Clique em “itens” para ver o que foi lançado."/>;
  if (user.consolidated) {
    return <div className="section-gap">{header}<ComandaTabs active="historico" isAdmin={isAdmin}/>
      <EmptyState icon={Store} title="Escolha uma loja" description="As comandas são de cada loja. Escolha a loja no seletor do menu para ver o histórico dela."/></div>;
  }

  const query = await searchParams;
  const page = Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1);
  const paramStatus = query.status && query.status in statusByParam ? (query.status as keyof typeof statusByParam) : undefined;
  const filters: HistoryFilters = {
    q: query.q?.trim().slice(0, 120) || undefined,
    comandaId: /^[0-9a-f-]{36}$/i.test(query.comanda ?? "") ? query.comanda : undefined,
    status: paramStatus ? statusByParam[paramStatus] : undefined,
    from: isDate(query.from) ? query.from : undefined,
    to: isDate(query.to) ? query.to : undefined,
  };
  const hasFilters = Boolean(filters.q || filters.comandaId || filters.status || filters.from || filters.to);
  const [{ rows, items }, stats, comandas] = await Promise.all([
    listComandaHistory(filters, page, PER_PAGE),
    // Os números dos cartões de filtro valem para o filtro de busca, de comanda e de período, não para a situação escolhida.
    comandaHistoryStats({ ...filters, status: undefined }),
    pool.query<{ id: string; number: number }>("SELECT id,number FROM comandas ORDER BY number"),
  ]);
  const total = rows[0]?.total_count ?? 0;
  const canViewSales = hasPermission(user, permissions.SALES_VIEW);
  const byOrder = new Map<string, typeof items>();
  for (const item of items) byOrder.set(item.session_id, [...(byOrder.get(item.session_id) ?? []), item]);

  return <div className="section-gap">
    {header}
    <ComandaTabs active="historico" isAdmin={isAdmin}/>

    <section className="stat-grid" aria-label="Resumo do período e dos filtros">
      <StatCard icon={Receipt} label="Atendimentos" value={stats.total} hint={`${stats.open} aberto(s) agora`}/>
      <StatCard icon={CheckCircle2} tone="info" label="Cobrados" value={stats.closed} hint={`${formatMoney(stats.closedCents)} em contas cobradas`}/>
      <StatCard icon={Ban} label="Cancelados" value={stats.canceled} hint="Fechados sem cobrança"/>
      <StatCard icon={Wallet} label="Ticket médio" value={stats.closed ? formatMoney(Math.round(stats.closedCents / stats.closed)) : "—"} hint="Das contas cobradas"/>
    </section>

    <FilterBar clearHref={BASE} hasFilters={hasFilters}>
      <SearchField defaultValue={query.q} placeholder="Nome do cliente" label="Cliente"/>
      <label className="toolbar-field">Comanda<select className="field" name="comanda" defaultValue={filters.comandaId ?? ""}><option value="">Todas</option>{comandas.rows.map((row) => <option key={row.id} value={row.id}>{row.number}</option>)}</select></label>
      <label className="toolbar-field">De<input className="field" type="date" name="from" defaultValue={filters.from}/></label>
      <label className="toolbar-field">Até<input className="field" type="date" name="to" defaultValue={filters.to}/></label>
      <Chips label="Situação" items={[
        { label: "Todos", href: queryHref(BASE, query, { status: null }), active: !paramStatus, count: stats.total },
        { label: "Cobradas", href: queryHref(BASE, query, { status: "closed" }), active: paramStatus === "closed", count: stats.closed },
        { label: "Canceladas", href: queryHref(BASE, query, { status: "canceled" }), active: paramStatus === "canceled", count: stats.canceled },
        { label: "Abertas", href: queryHref(BASE, query, { status: "open" }), active: paramStatus === "open", count: stats.open, tone: stats.open ? "warn" : undefined },
      ]}/>
    </FilterBar>

    <section className="card" aria-label="Atendimentos">
      <div className="panel-head"><h2 className="panel-title">{total} atendimento(s)</h2></div>
      {rows.length ? <div className="table-wrap"><table>
        <thead><tr><th>Comanda</th><th>Cliente</th><th>Quando</th><th>Itens</th><th className="num">Total</th><th>Situação</th></tr></thead>
        <tbody>{rows.map((row) => {
          const lines = byOrder.get(row.id) ?? [];
          return <tr key={row.id}>
            <td><Link className="link-row" href={`/admin/comandas/${row.comanda_id}`} title="Abrir a comanda"><b>{row.number}</b></Link></td>
            <td className="cell-wrap"><span className="cell-main"><b>{row.player_name}{row.provisional && <> <Badge tone="info">Provisório</Badge></>}</b><small>Aberta por {row.opened_by_name}</small></span></td>
            <td><span className="cell-main"><DateTimeCell value={row.opened_at}/><small>{row.closed_at ? `até ${formatDateTime(row.closed_at)}` : "ainda aberta"}</small></span></td>
            <td className="cell-wrap">{lines.length
              ? <details><summary>{row.units} {row.units === 1 ? "item" : "itens"}</summary><ul className="history-items">{lines.map((line) => <li key={`${line.product_name}:${line.unit_price_cents}`}>
                <span>{line.quantity}× {line.product_name}</span><span className="muted">{formatMoney(line.unit_price_cents * line.quantity)}</span></li>)}</ul></details>
              : <span className="muted">Nenhum item</span>}</td>
            <td className="num"><b>{formatMoney(row.total_cents)}</b></td>
            <td className="cell-wrap">
              {row.status === "OPEN" && <Badge tone="warn" dot>Aberta</Badge>}
              {row.status === "CLOSED" && <span className="cell-main"><Badge tone="ok" dot>Cobrada</Badge>{row.closed_by_name && <small>por {row.closed_by_name}</small>}
                {row.sale_id !== null && (canViewSales ? <small><Link className="link-row" href={`/admin/sales/${row.sale_id}`}>{saleNumber(row.sale_id)}</Link></small> : <small>{saleNumber(row.sale_id)}</small>)}</span>}
              {row.status === "CANCELED" && <span className="cell-main"><Badge tone="neutral" dot>Cancelada</Badge>{row.cancel_reason && <small>{row.cancel_reason}</small>}</span>}
              {isAdmin && <small className="block"><Link className="link-row" href={`/admin/comandas/auditoria?comanda=${row.comanda_id}`}>Registros</Link></small>}
            </td>
          </tr>;
        })}</tbody>
      </table></div> : <EmptyState icon={Receipt} title="Nenhum atendimento encontrado" description={hasFilters ? "Nenhum atendimento corresponde aos filtros." : "Os atendimentos aparecem aqui conforme as comandas forem abertas e cobradas."}
        action={hasFilters ? <Link className="btn btn-ghost btn-sm" href={BASE}>Limpar filtros</Link> : undefined}/>}
    </section>
    <Pagination pathname={BASE} query={query} page={page} perPage={PER_PAGE} total={total}/>
  </div>;
}

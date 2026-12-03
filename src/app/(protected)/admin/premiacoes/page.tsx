import { Boxes, Store, Trophy, Wallet } from "lucide-react";
import { PrizeScanner } from "@/components/prize-scanner";
import { DateTimeCell, EmptyState, PageHeader, StatCard } from "@/components/ui";
import { formatMoney } from "@/lib/money";
import { permissions } from "@/modules/auth/permissions";
import { requirePermission } from "@/modules/auth/session";
import { listPrizeAwards, prizeSummary } from "@/modules/prizes/service";

export const dynamic = "force-dynamic";

export default async function PrizesPage() {
  const user = await requirePermission(permissions.STOCK_MANAGE);
  const header = <PageHeader eyebrow="Operação" title="Premiações" description="Leia os produtos que serão entregues como prêmio e dê baixa no estoque. Não é venda: não gera pagamento nem lançamento no financeiro."/>;
  if (user.consolidated) {
    return <div className="section-gap">{header}
      <EmptyState icon={Store} title="Escolha uma loja" description="A baixa sai do estoque de uma loja. Escolha a loja no seletor do menu para registrar a premiação."/>
    </div>;
  }
  const [history, summary] = await Promise.all([listPrizeAwards(30), prizeSummary()]);

  return <div className="section-gap">
    {header}
    <PrizeScanner/>

    <section className="stat-grid" aria-label="Resumo dos últimos 30 dias">
      <StatCard icon={Trophy} label="Premiações" value={summary.awards} hint="Últimos 30 dias"/>
      <StatCard icon={Boxes} label="Unidades entregues" value={summary.units} hint="Últimos 30 dias"/>
      <StatCard icon={Wallet} tone="warn" label="Custo dos prêmios" value={formatMoney(summary.costCents)} hint="A preço de custo, últimos 30 dias"/>
    </section>

    <section className="card" aria-label="Histórico de premiações">
      <div className="panel-head"><div><h2 className="panel-title">Histórico</h2><p className="panel-desc">As 30 premiações mais recentes desta loja. Cada uma também aparece em Estoque, Movimentações.</p></div></div>
      {history.length ? <div className="table-wrap"><table>
        <thead><tr><th>Data</th><th>Motivo</th><th>Produtos</th><th className="num">Unidades</th><th className="num">Custo</th><th>Quem registrou</th></tr></thead>
        <tbody>{history.map((award) => <tr key={award.id}>
          <td><DateTimeCell value={award.created_at}/></td>
          <td className="cell-wrap"><b>{award.reason}</b></td>
          <td className="cell-wrap">{award.items.map((item) => `${item.quantity}× ${item.name}`).join(", ")}</td>
          <td className="num">{award.total_quantity}</td>
          <td className="num">{formatMoney(award.total_cost_cents)}</td>
          <td>{award.user_name}</td>
        </tr>)}</tbody>
      </table></div> : <EmptyState icon={Trophy} title="Nenhuma premiação ainda" description="Quando você registrar a primeira, ela aparece aqui."/>}
    </section>
  </div>;
}

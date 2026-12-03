import { z } from "zod";
import { pool } from "@/db";
import { AppError } from "@/lib/errors";
import { lockStock, setStock } from "@/modules/stock/ledger";

/* Premiação: produtos que a loja entrega como prêmio (torneio, sorteio). Baixa o estoque e guarda o histórico com o custo, mas não é venda:
 * não cria venda, pagamento, conta a receber nem lançamento no financeiro. Tudo numa transação: ou baixa todos os produtos, ou nenhum. */

const awardSchema = z.object({
  reason: z.string().trim().min(5, "Informe para quê é a premiação (pelo menos 5 letras), por exemplo o nome do torneio.").max(160, "O motivo tem no máximo 160 letras."),
  items: z.array(z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1, "A quantidade mínima é 1.").max(9999) })).min(1, "Leia ao menos um produto.").max(100, "Máximo de 100 produtos por premiação."),
});

export type PrizeLine = { productId: string; name: string; sku: string; quantity: number; unitCostCents: number };
export type PrizeResult = { id: string; totalQuantity: number; totalCostCents: number; lines: PrizeLine[] };

export async function createPrizeAward(input: unknown, userId: string): Promise<PrizeResult> {
  const parsed = awardSchema.parse(input);
  // O mesmo produto lido duas vezes vira uma linha só.
  const wanted = new Map<string, number>();
  for (const item of parsed.items) wanted.set(item.productId, (wanted.get(item.productId) ?? 0) + item.quantity);
  const ids = [...wanted.keys()];

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Trava os produtos e lê o saldo e o custo da loja ativa (falha se não houver loja ativa, como na visão de todas as lojas).
    const levels = await lockStock(client, ids);
    const products = (await client.query<{ id: string; name: string; sku: string }>(
      "SELECT id,name,sku FROM products WHERE id=ANY($1::uuid[]) AND (store_id IS NULL OR store_id=app_current_store())", [ids])).rows;
    if (products.length !== ids.length) throw new AppError("Um dos produtos não existe nesta loja.", 404, "PRODUCT_NOT_FOUND");
    products.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

    const short = products.filter((product) => (levels.get(product.id)?.quantity ?? 0) < wanted.get(product.id)!);
    if (short.length) {
      const detail = short.map((product) => `${product.name} (há ${levels.get(product.id)?.quantity ?? 0}, pediu ${wanted.get(product.id)})`).join("; ");
      throw new AppError(`Estoque insuficiente: ${detail}.`, 409, "INSUFFICIENT_STOCK");
    }

    const awardId = (await client.query<{ id: string }>("INSERT INTO prize_awards (reason,created_by_id) VALUES ($1,$2) RETURNING id", [parsed.reason, userId])).rows[0].id;
    const lines: PrizeLine[] = [];
    for (const product of products) {
      const quantity = wanted.get(product.id)!;
      const level = levels.get(product.id)!;
      const next = level.quantity - quantity;
      await setStock(client, product.id, next);
      await client.query(`INSERT INTO stock_movements (product_id,type,quantity_delta,previous_quantity,new_quantity,user_id,notes,prize_award_id)
        VALUES ($1,'PRIZE',$2,$3,$4,$5,$6,$7)`, [product.id, -quantity, level.quantity, next, userId, `Premiação: ${parsed.reason}`, awardId]);
      await client.query("INSERT INTO prize_award_items (award_id,product_id,product_name,quantity,unit_cost_cents) VALUES ($1,$2,$3,$4,$5)", [awardId, product.id, product.name, quantity, level.costCents]);
      lines.push({ productId: product.id, name: product.name, sku: product.sku, quantity, unitCostCents: level.costCents });
    }
    const totalQuantity = lines.reduce((sum, line) => sum + line.quantity, 0);
    const totalCostCents = lines.reduce((sum, line) => sum + line.quantity * line.unitCostCents, 0);
    await client.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,after) VALUES ($1,'PRIZE_AWARD','prize_award',$2,$3)",
      [userId, awardId, JSON.stringify({ reason: parsed.reason, totalQuantity, totalCostCents, items: lines.map((line) => ({ productId: line.productId, quantity: line.quantity, unitCostCents: line.unitCostCents })) })]);
    await client.query("COMMIT");
    return { id: awardId, totalQuantity, totalCostCents, lines };
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

export type PrizeHistoryRow = {
  id: string; reason: string; created_at: Date; user_name: string; total_quantity: number; total_cost_cents: number;
  items: { name: string; quantity: number; unitCostCents: number }[];
};

/** As premiações mais recentes da loja ativa, com os itens e o custo. */
export async function listPrizeAwards(limit = 30) {
  return (await pool.query<PrizeHistoryRow>(`SELECT a.id,a.reason,a.created_at,u.name AS user_name,
      sum(i.quantity)::int AS total_quantity,sum(i.quantity::bigint*i.unit_cost_cents)::float8 AS total_cost_cents,
      json_agg(json_build_object('name',i.product_name,'quantity',i.quantity,'unitCostCents',i.unit_cost_cents) ORDER BY i.product_name) AS items
    FROM prize_awards a JOIN users u ON u.id=a.created_by_id JOIN prize_award_items i ON i.award_id=a.id
    GROUP BY a.id,a.reason,a.created_at,u.name ORDER BY a.created_at DESC LIMIT $1`, [limit])).rows;
}

/** Resumo dos últimos 30 dias da loja ativa. */
export async function prizeSummary() {
  const row = (await pool.query<{ awards: number; units: number; cost_cents: number }>(`SELECT count(DISTINCT a.id)::int AS awards,COALESCE(sum(i.quantity),0)::int AS units,COALESCE(sum(i.quantity::bigint*i.unit_cost_cents),0)::float8 AS cost_cents
    FROM prize_awards a JOIN prize_award_items i ON i.award_id=a.id WHERE a.created_at >= now() - interval '30 days'`)).rows[0];
  return { awards: row.awards, units: row.units, costCents: row.cost_cents };
}
